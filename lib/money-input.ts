// UI amounts are thousands of VND. Keep conversion exact down to one đồng.
export function toThousands(value: unknown) {
  if (value == null || value === "") return "";
  const vnd = Number(value);
  const fraction = String(vnd % 1000).padStart(3, "0").replace(/0+$/, "");
  return String(Math.floor(vnd / 1000)) + (fraction ? "," + fraction : "");
}

export function toVnd(value: string | number) {
  const text = String(value);
  if (!/^[0-9]+([,.][0-9]{1,3})?$/.test(text)) return NaN;
  const [whole, fraction = ""] = text.split(/[,.]/);
  const vnd = Number(whole + fraction.padEnd(3, "0"));
  return Number.isSafeInteger(vnd) ? vnd : NaN;
}
