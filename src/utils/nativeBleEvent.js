function parseJsonValue(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(String(value));
  } catch (_) {
    return null;
  }
}

function parseNativeBleMessage(raw) {
  let value = parseJsonValue(raw) || raw;
  if (value && typeof value === 'object' && value.msg != null) {
    value = parseJsonValue(value.msg) || value.msg;
  }
  if (!value || typeof value !== 'object') return null;
  return {
    ...value,
    data: parseJsonValue(value.data) || value.data || {},
  };
}

module.exports = {parseJsonValue, parseNativeBleMessage};
