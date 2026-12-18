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

# Rejected uploads are quarantined under rejected/ so a wrong rejection can be
# reprocessed (bug 005), but untrusted files are not kept for long.
resource "aws_s3_bucket_lifecycle_configuration" "photos" {
  bucket = aws_s3_bucket.photos.id

  rule {
    id     = "expire-rejected-uploads"
    status = "Enabled"
    filter {
      prefix = "rejected/"
    }
    expiration {
      days = 7
    }
  }

  # Uploads that were started but never finished still cost storage.
  rule {
    id     = "abort-incomplete-uploads"
    status = "Enabled"
    filter {}
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}
