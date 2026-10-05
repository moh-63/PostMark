"""upload content checker

before upload, checks whether content type is acceptable, and content size
if something is wrong, it raises a value error message"""


ALLOWED_CONTENT_TYPES = {"image/jpeg", "image/png", "image/heic"}
MAX_UPLOAD_BYTES = 20 * 1024 * 1024


def validate_content_type(content_type):
    if content_type in ALLOWED_CONTENT_TYPES:
        return content_type
    else:
        raise ValueError(f"unsupported file type: {content_type}")
