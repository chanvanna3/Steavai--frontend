export function geminiFallbackTarget(status) {
  if (status === 401 || status === 403) return "key";
  if ([0, 400, 404, 429, 500, 502, 503, 504].includes(status)) return "model";
  return "stop";
}
