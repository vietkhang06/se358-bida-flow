"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Asset = { id: string; productId: string };
async function saveThumbnail(file: File, id: string) {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 384 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const image = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", 0.7));
    if (image && image.size <= 65536) {
      await fetch("/api/images/" + id + "/thumbnail", {
        method: "PUT", body: image, headers: { "Content-Type": image.type },
      });
    }
  } finally { bitmap.close(); }
}
export function ProductImages({ products, editable = false }: { products: { id: string; name: string }[]; editable?: boolean }) {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/images", { signal: controller.signal }).then(async response => {
      if (response.ok) setAssets((await response.json() as { data: Asset[] }).data);
    }).catch(() => undefined);
    return () => controller.abort();
  }, []);
  const asset = assets.find(item => item.productId === selected);
  async function update(file?: File) {
    if (busy || !selected || (!file && !asset)) return;
    setBusy(true);
    setError("");
    try {
      if (file && (file.size > 262144 || !["image/png","image/jpeg","image/webp"].includes(file.type))) {
        throw new Error("Chọn ảnh PNG, JPEG hoặc WebP không quá 256 KB.");
      }
      const params = new URLSearchParams({ purpose: "PRODUCT", productId: selected });
      if (asset) params.set("replaceId", asset.id);
      const response = file ? await fetch("/api/images?" + params, {
        method: "POST", headers: { "Content-Type": file.type }, body: file,
      }) : await fetch("/api/images/" + asset?.id, { method: "DELETE" });
      if (!response.ok) throw new Error((await response.json() as { error?: string }).error || "Không thể cập nhật ảnh.");
      const data: Asset | null = file ? (await response.json() as { data: Asset }).data : null;
      if (file && data) await saveThumbnail(file, data.id).catch(() => undefined);
      setAssets(previous => [...previous.filter(item => item.productId !== selected), ...(data ? [data] : [])]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Không thể cập nhật ảnh."); }
    finally { setBusy(false); }
  }
  if (!editable && !assets.length) return null;
  return <details className="my-3 rounded-lg border p-3">
    <summary className="cursor-pointer font-medium">Ảnh sản phẩm</summary>
    {editable ? <div className="mt-3 flex flex-wrap items-center gap-3">
      <label>Sản phẩm <select disabled={busy} className="rounded border bg-background p-2" value={selected} onChange={event => setSelected(event.target.value)}><option value="">Chọn sản phẩm</option>{products.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      {asset && <picture><img src={"/api/images/" + asset.id + "?variant=thumbnail"} alt="Ảnh sản phẩm hiện tại" className="size-16 rounded object-cover" /></picture>}
      <label>{asset ? "Thay ảnh" : "Tải ảnh"}<Input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy || !selected} onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void update(file);
      }} /></label>
      {asset && <Button variant="outline" disabled={busy} onClick={() => void update()}>Gỡ ảnh</Button>}
      {error && <p role="alert">{error}</p>}
    </div> : <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">{products.flatMap(product => {
      const image = assets.find(item => item.productId === product.id);
      return image ? [<li key={product.id}><picture><img loading="lazy" className="size-16 rounded object-cover" alt="" src={"/api/images/" + image.id + "?variant=thumbnail"} /></picture><span>{product.name}</span></li>] : [];
    })}</ul>}
  </details>;
}