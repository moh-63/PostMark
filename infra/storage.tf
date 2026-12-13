# Photos bucket: originals (uploads/) and, later, thumbnails.
resource "aws_s3_bucket" "photos" {
  # Kept as-is (not renamed with local.name): changing it would replace the
  # bucket and delete the photos already uploaded.
  bucket_prefix = "postmark-photos-"
}

# Photos are private: GPS data is sensitive. Everything is served through
# short-lived signed URLs, never public links.
resource "aws_s3_bucket_public_access_block" "photos" {
  bucket                  = aws_s3_bucket.photos.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
