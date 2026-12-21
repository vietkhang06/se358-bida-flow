import { Input } from "@/components/ui/input";
import { toVnd } from "@/lib/money-input";

type Props = {
  id: string;
  value: string;
  onChange: (text: string) => void;
  disabled?: boolean;
  required?: boolean;
  min?: number;
  max?: number;
};

export function MoneyInput({ id, value, onChange, disabled, required, min = 0, max }: Props) {
  const amount = toVnd(value);
  const error = !value ? "" : !Number.isFinite(amount) ? "Nhập số nghìn đồng, ví dụ 30 hoặc 30,5."
    : amount < min ? `Tối thiểu ${min.toLocaleString("vi-VN")} đ.`
    : max !== undefined && amount > max ? `Còn phải thu ${max.toLocaleString("vi-VN")} đ.` : "";

  return <>
    <Input id={id} inputMode="decimal" required={required} disabled={disabled}
      value={value} placeholder="Nhập nghìn đồng" aria-describedby={id + "-result"}
      aria-invalid={!!error} ref={(node) => { node?.setCustomValidity(error); }}
      onChange={(event) => onChange(event.target.value)} />
    <p id={id + "-result"} aria-live="polite" className={error ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
      {error || (value ? `${amount.toLocaleString("vi-VN")} đ` : "Nhập 30 = 30.000 đ")}
    </p>
  </>;
}
