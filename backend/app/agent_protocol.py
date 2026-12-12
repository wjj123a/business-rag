"""Small boundary between the planner, the tool registry and the storefront."""

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Protocol

from pydantic import BaseModel
from sqlalchemy.orm import Session


@dataclass
class Result:
    text: str
    data: dict = field(default_factory=dict)
    # Server-only snapshot. Never put it in an observation, trace or provider request.
    preview: dict | None = None
    code: str = "ok"


@dataclass(frozen=True)
class Tool:
    description: str
    args: type[BaseModel]
    run: Callable[[Session, object, dict], Result]
    login: bool = True
    write: bool = False  # run may only PREVIEW a mutation. The confirmation endpoint owns writes.

    def schema(self, name):
        schema = self.args.model_json_schema()
        schema["additionalProperties"] = False
        return {"name": name, "description": self.description, "parameters": schema}


@dataclass(frozen=True)
class Call:
    name: str
    args: object = field(default_factory=dict)


@dataclass
class Decision:
    calls: list[Call] = field(default_factory=list)
    select: list[int] = field(default_factory=list)
    usage: dict = field(default_factory=dict)


class LLMProvider(Protocol):
    async def decide(
        self, request: dict, tools: list[dict], observations: list[dict]
    ) -> Decision: ...


@dataclass
class Outcome:
    text: str
    trace: list[dict]
    usage: dict
    preview: dict | None
    context: dict
    status: str
