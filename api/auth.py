"""Who is calling? Read from the token API Gateway already verified.

The JWT authorizer on API Gateway checks the Cognito token's signature,
expiry, issuer and client id BEFORE the Lambda runs; a bad token never
reaches Python. So here we only read the verified claims Mangum passes along
in the request scope. The user id is the token's `sub`: a stable,
never-reused id for the Cognito user, and the key of all their data.
"""

from typing import Annotated

from fastapi import Depends, HTTPException, Request, status


def current_user(request: Request) -> str:
    event = request.scope.get("aws.event") or {}
    try:
        return event["requestContext"]["authorizer"]["jwt"]["claims"]["sub"]
    except KeyError, TypeError:
        # Only reachable if a route was deployed without the authorizer.
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not signed in") from None


UserId = Annotated[str, Depends(current_user)]
