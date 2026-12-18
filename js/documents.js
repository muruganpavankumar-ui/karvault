/* KarVault documents: private car-document uploads. */
import { $, data, mainMsg, me, refresh, sb } from "./shared.js?v=202612181930";

export const DOC_MAX_BYTES = 10 * 1024 * 1024; // matches the bucket limit
export const DOC_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif",
                   "image/heic", "image/heif", "application/pdf"];
export async function onUploadDoc(e) {
  e.preventDefault();
  const f = new FormData(e.target);
  const fileInput = e.target.querySelector('[name="file"]');
  const file = (fileInput && fileInput.files && fileInput.files[0]) ||
    f.get("file");
  if (!file || !file.size) return mainMsg("Choose a file first.", "error");
  if (file.size > DOC_MAX_BYTES)
    return mainMsg("That file is over 10 MB — documents must be 10 MB or smaller.", "error");
  // Some phones report no MIME type for HEIC; fall back to extension.
  const extOk = /\.(jpe?g|png|webp|gif|heic|heif|pdf)$/i.test(file.name || "");
  if (!DOC_TYPES.includes(file.type) && !(file.type === "" && extOk))
    return mainMsg("Only photos (JPEG, PNG, WebP, HEIC) and PDFs can be uploaded.", "error");
  const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const path = me.id + "/" + Date.now() + "-" + safe;
  const { error: upErr } = await sb.storage.from("documents").upload(path, file);
  if (upErr) return mainMsg("Upload failed: " + upErr.message, "error");
  const { error } = await sb.from("documents").insert({
    owner_id: me.id, car_id: data.cars[0] ? data.cars[0].id : null,
    name: f.get("name").trim(), storage_path: path });
  if (error) {
    // Don't leave an orphaned file behind a failed row insert.
    await sb.storage.from("documents").remove([path]);
    return mainMsg(error.message, "error");
  }
  await refresh("Document uploaded.");
}
