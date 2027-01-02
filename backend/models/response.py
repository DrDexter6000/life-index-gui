"""Unified API response models."""

from typing import Any, Generic, TypeVar

from fastapi.responses import JSONResponse
from pydantic import BaseModel

T = TypeVar("T")


class APIResponse(BaseModel, Generic[T]):
    """Standard response envelope for all API endpoints."""

    ok: bool
    data: T | None = None
    error: dict[str, Any] | None = None
    meta: dict[str, Any] | None = None

    @classmethod
    def success(
        cls, data: T, meta: dict[str, Any] | None = None
    ) -> "APIResponse[T]":
        return cls(ok=True, data=data, meta=meta)

    @classmethod
    def error_response(
        cls,
        code: str,
        message: str,
        details: dict[str, Any] | None = None,
    ) -> "APIResponse[None]":
        error_dict: dict[str, Any] = {"code": code, "message": message}
        if details is not None:
            error_dict["details"] = details
        return cls(ok=False, error=error_dict)


def verbatim_success(data: Any) -> JSONResponse:
    """Send a ``200`` success envelope exactly as the route assembled it.

    For routes whose typed ``response_model`` describes CLI-owned values.
    FastAPI does not re-validate a ``Response``, so the model documents the
    contract without coercing, padding or rejecting what the CLI reported: a
    write the CLI already committed never turns into a ``500`` here.
    ``backend/test_openapi_contract.py`` holds the model to the wire shape.
    """
    return JSONResponse(status_code=200, content=APIResponse.success(data).model_dump())
