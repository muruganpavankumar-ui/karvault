-- Remove documents-bucket object metadata as part of the 2026-12-17 wipe.
-- Direct deletes on storage.objects are blocked unless this setting is on.
-- Note: this removes metadata rows; underlying files become orphaned and
-- inaccessible (private bucket, no signed URLs). Full file removal needs
-- the Storage API with a secret key, which is never shared in chat.
set local storage.allow_delete_query = 'true';
delete from storage.objects where bucket_id = 'documents';
