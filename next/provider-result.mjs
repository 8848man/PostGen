import { redactSensitiveText } from './redact.mjs';

// All content providers cross this boundary before a result reaches Core.
// Rebuild only schema-declared fields, reject invalid sizes and values, and
// redact every string. Source IDs and body structure are checked afterward by
// generatePlan/generateDraft against the selected job's sources.
export function acceptProviderObject(value, schema, label = '결과') {
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} 객체가 없습니다.`);
    const out = {};
    for (const name of schema.required || []) if (!Object.hasOwn(value, name)) throw new Error(`${label}.${name} 항목이 없습니다.`);
    for (const [name, child] of Object.entries(schema.properties || {})) if (Object.hasOwn(value, name)) out[name] = acceptProviderObject(value[name], child, `${label}.${name}`);
    return out;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length > (schema.maxItems || 100)) throw new Error(`${label} 목록 형식이나 개수가 맞지 않습니다.`);
    return value.map((item, index) => acceptProviderObject(item, schema.items, `${label}[${index + 1}]`));
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string' || value.length > 100_000 || schema.enum && !schema.enum.includes(value)) throw new Error(`${label} 값이 올바르지 않습니다.`);
    return redactSensitiveText(value);
  }
  if (schema.type === 'integer') {
    if (!Number.isInteger(value) || value < 0 || value > 100_000) throw new Error(`${label} 숫자가 올바르지 않습니다.`);
    return value;
  }
  if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error(`${label} 값이 올바르지 않습니다.`);
    return value;
  }
  throw new Error(`${label} 형식을 알 수 없습니다.`);
}
