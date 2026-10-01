"""Hello-world Lambda handler.

AWS calls `handler(event, context)` for every request. API Gateway expects
a dict back with a status code, headers and a string body. This is replaced
by FastAPI + Mangum once the pipeline is proven end to end.
"""

import json

from api.config import APP_NAME


def handler(event, context):
    return {
        "statusCode": 200,
        "headers": {"Content-Type": "application/json"},
        "body": json.dumps({"message": f"Hello from {APP_NAME}"}),
    }
