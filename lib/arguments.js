// Checks the arguments of a tool against its input schema before anything is called.
//
// Without this the API answers in its own words, about its own fields, and a misspelled argument is
// dropped in silence while the caller is told it worked. A number or an object sent as a string is
// accepted: some clients do that.
//
// Same rules and messages as App\Service\Mcp\Arguments on the hosted server.

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const notInList = (allowed, name) => new Error(`${name} must be one of: ${allowed.join(', ')}.`);

function decoded(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}

// Returns the arguments with types and enum values as in the schema; the ones left empty are gone.
export function check(schema, args, path = '') {
  const properties = schema.properties ?? {};
  const clean = {};

  for (const [name, value] of Object.entries(args ?? {})) {
    if (!Object.hasOwn(properties, name)) {
      const names = Object.keys(properties);
      throw new Error(`Unknown argument "${path}${name}". ${names.length === 0 ? 'This tool takes none.' : `Expected: ${names.join(', ')}.`}`);
    }

    const result = checkValue(properties[name], value, path + name);
    if (result !== undefined) clean[name] = result;
  }

  for (const name of schema.required ?? []) {
    if (!Object.hasOwn(clean, name)) throw new Error(`${path}${name} is required.`);
  }

  return clean;
}

// undefined = nothing was given
function checkValue(schema, value, name) {
  if (value === undefined || value === null) return undefined;
  if (value === '' && (schema.type !== 'string' || schema.enum)) return undefined;

  switch (schema.type) {
    case 'integer': return checkInteger(schema, value, name);
    case 'boolean': return checkBoolean(value, name);
    case 'array': return checkList(schema, value, name);
    case 'object': return checkObject(schema, value, name);
    default: return checkString(schema, value, name);
  }
}

function checkInteger(schema, value, name) {
  if (typeof value === 'string' && /^-?\d{1,15}$/.test(value.trim())) value = Number(value.trim());

  const { minimum: min, maximum: max } = schema;
  if (!Number.isInteger(value) || (min !== undefined && value < min) || (max !== undefined && value > max)) {
    let range = '';
    if (min !== undefined && max !== undefined) range = ` from ${min} to ${max}`;
    else if (min !== undefined) range = `, ${min} or more`;
    throw new Error(`${name} must be a whole number${range}.`);
  }
  if (schema.enum && !schema.enum.includes(value)) throw notInList(schema.enum, name);

  return value;
}

function checkBoolean(value, name) {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : value;
  if (text === true || text === 'true') return true;
  if (text === false || text === 'false') return false;
  throw new Error(`${name} must be true or false.`);
}

function checkString(schema, value, name) {
  if (schema.enum) {
    const found = typeof value === 'string' && schema.enum.find((allowed) => allowed.toLowerCase() === value.trim().toLowerCase());
    if (!found) throw notInList(schema.enum, name);
    return found;
  }

  if (typeof value !== 'string') throw new Error(`${name} must be a text.`);
  if (schema.maxLength !== undefined && [...value].length > schema.maxLength) {
    throw new Error(`${name} must be at most ${schema.maxLength} characters long.`);
  }

  return value;
}

function checkList(schema, value, name) {
  value = decoded(value);
  if (!Array.isArray(value)) throw new Error(`${name} must be a list.`);

  const min = schema.minItems ?? 0;
  if (value.length < min || value.length > (schema.maxItems ?? Infinity)) {
    throw new Error(`${name} must have ${schema.maxItems !== undefined ? `from ${min} to ${schema.maxItems} items` : `at least ${min} item`}.`);
  }

  return value.map((item, i) => {
    const result = checkValue(schema.items, item, `${name}[${i}]`);
    if (result === undefined) throw new Error(`${name}[${i}] is empty.`);
    return result;
  });
}

function checkObject(schema, value, name) {
  value = decoded(value);
  if (!isObject(value) && !(Array.isArray(value) && value.length === 0)) throw new Error(`${name} must be an object.`);

  return check(schema, value, `${name}.`);
}
