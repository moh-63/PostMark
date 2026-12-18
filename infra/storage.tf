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

# Browsers may POST uploads (presigned) and GET thumbnails (signed URLs, also
# read into a canvas by the recap page) only from our own web origins.
resource "aws_s3_bucket_cors_configuration" "photos" {
  bucket = aws_s3_bucket.photos.id
  cors_rule {
    allowed_methods = ["POST", "GET"]
    allowed_origins = local.allowed_origins
    allowed_headers = ["*"]
    max_age_seconds = 3600
  }
}
