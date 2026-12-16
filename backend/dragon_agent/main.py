"""Local LangGraph worker. The desktop owns all external capabilities."""

import asyncio
import sys
from collections.abc import Awaitable, Callable
from contextlib import suppress
from pathlib import Path
from typing import Any, Literal, TypedDict
from uuid import uuid4

from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt
from pydantic import BaseModel, ConfigDict, Field

# Isolated Python omits the script directory. Admit only this packaged source directory.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from retrieval import SearchInput, search  # noqa: E402


class Frame(BaseModel):
    model_config = ConfigDict(extra="forbid")
    v: Literal[1]
    type: Literal["call", "result", "cancel", "withdraw"]
    id: str = Field(min_length=1, max_length=128)
    method: str | None = None
    scope: str | None = None
    params: dict[str, Any] = Field(default_factory=dict)
    result: Any = None
    error: dict[str, str] | None = None


class HostError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class GraphInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    thread: str = Field(pattern=r"^[a-zA-Z0-9:_-]{1,220}$")
    start: Literal["planning", "confirmation", "executing", "reviewing"] = "planning"
    children_group: str | None = Field(default=None, pattern=r"^[a-zA-Z0-9:_-]{1,180}$")
    concurrency: int = Field(default=3, ge=1, le=8)
    resume_confirmation: bool = False
    plan_version: int | None = Field(default=None, ge=1, le=3)


class State(TypedDict, total=False):
    route: str
    event_seq: int
    approval: dict[str, Any]
    decision: dict[str, Any]


HostCall = Callable[[str, dict[str, Any]], Awaitable[Any]]


def agent_graph(host: HostCall):
    async def context(_: State) -> State:
        step = await host("agent.context", {})
        return {"event_seq": step["seq"]}

    async def model(_: State) -> State:
        step = await host("agent.model", {})
        return {"route": step["route"], "event_seq": step["seq"]}

    async def tools(_: State) -> State:
        step = await host("agent.tools", {})
        return {"route": step["route"], "event_seq": step["seq"]}

    async def evidence(_: State) -> State:
        step = await host("agent.evidence", {})
        return {"route": step["route"], "event_seq": step["seq"]}

    graph = StateGraph(State)
    graph.add_node("context", context)
    graph.add_node("model", model)
    graph.add_node("tools", tools)
    graph.add_node("evidence", evidence)
    graph.add_edge(START, "context")
    graph.add_edge("context", "model")
    graph.add_conditional_edges("model", lambda s: s["route"], {"tools": "tools", "evidence": "evidence"})
    graph.add_conditional_edges("tools", lambda s: s["route"], {"tools": "tools", "context": "context"})
    graph.add_conditional_edges("evidence", lambda s: s["route"], {"context": "context", "done": END})
    return graph


def collaboration_graph(host: HostCall):
    async def planning(_: State) -> State:
        await host("collaboration.planning", {})
        return {"decision": {}}

    async def prepare(_: State) -> State:
        approval = await host("collaboration.confirmation", {})
        return {"approval": approval}

    def confirmation(state: State) -> State:
        decision = interrupt(state["approval"])
        return {"decision": decision}

    async def decide(state: State) -> State:
        route = await host("collaboration.decision", {"decision": state.get("decision")})
        return {"route": route}

    def external_stage(stage: str):
        async def run(_: State) -> State:
            route = await host("collaboration." + stage, {})
            return {"route": route}
        return run

    graph = StateGraph(State)
    graph.add_node("planning", planning)
    graph.add_node("prepare", prepare)
    graph.add_node("confirmation", confirmation)
    graph.add_node("decide", decide)
    graph.add_node("executing", external_stage("executing"))
    graph.add_node("reviewing", external_stage("reviewing"))
    entry = {"planning": "planning", "confirmation": "prepare", "executing": "executing", "reviewing": "reviewing"}
    graph.add_conditional_edges(START, lambda s: s["route"], entry)
    graph.add_edge("planning", "prepare")
    graph.add_edge("prepare", "confirmation")
    graph.add_edge("confirmation", "decide")
    graph.add_conditional_edges("decide", lambda s: s["route"], entry)
    graph.add_conditional_edges("executing", lambda s: s["route"], {**entry, "done": END})
    graph.add_conditional_edges("reviewing", lambda s: s["route"], {**entry, "done": END})
    return graph


def interaction_graph():
    def await_user(_: State) -> State:
        # The actual card and user response live in the desktop. Persist a marker only.
        interrupt({"kind": "desktop-interaction"})
        return {}

    graph = StateGraph(State)
    graph.add_node("await_user", await_user)
    graph.add_edge(START, "await_user")
    graph.add_edge("await_user", END)
    return graph


class Transport:
    def __init__(self, saver: AsyncSqliteSaver):
        self.saver = saver
        self.active: dict[str, asyncio.Task] = {}
        self.replies: dict[str, asyncio.Future] = {}
        self.child_slots: dict[str, tuple[asyncio.Semaphore, int]] = {}

    @staticmethod
    def send(data: dict[str, Any]):
        sys.stdout.buffer.write(Frame.model_construct(v=1, **data).model_dump_json(exclude_unset=True).encode() + b"\n")
        sys.stdout.buffer.flush()

    async def host(self, scope: str, method: str, params: dict[str, Any]):
        key = str(uuid4())
        future = asyncio.get_running_loop().create_future()
        self.replies[key] = future
        try:
            self.send({"type": "call", "id": key, "scope": scope, "method": method, "params": params})
            return await future
        except asyncio.CancelledError:
            self.send({"type": "withdraw", "id": key, "scope": scope})
            raise
        finally:
            self.replies.pop(key, None)

    async def dispatch(self, frame: Frame):
        if frame.method == "ping":
            return "dragonagent-graph-v1"
        if frame.method == "rag.search":
            return await search(SearchInput.model_validate(frame.params),
                                lambda method, params: self.host(frame.id, method, params))
        if frame.method not in ("agent.run", "collaboration.run", "interaction.wait", "state.delete"):
            raise ValueError("未知编排方法。")
        args = GraphInput.model_validate(frame.params)

        async def host(method: str, params: dict[str, Any]):
            return await self.host(frame.id, method, params)

        if frame.method == "state.delete":
            prefix = args.thread + ":"
            threads = set()
            async for checkpoint in self.saver.alist(None):
                thread = checkpoint.config["configurable"]["thread_id"]
                if thread.startswith(prefix):
                    threads.add(thread)
            for thread in threads:
                await self.saver.adelete_thread(thread)
            return True
        if frame.method == "interaction.wait":
            app = interaction_graph().compile(checkpointer=self.saver)
        else:
            builder = agent_graph(host) if frame.method == "agent.run" else collaboration_graph(host)
            app = builder.compile(checkpointer=self.saver)
        config = {"configurable": {"thread_id": args.thread}, "recursion_limit": 1_000_000}
        initial: State = {"route": "context" if frame.method == "agent.run" else args.start}
        confirmation = None
        if frame.method == "collaboration.run" and args.resume_confirmation and args.start == "confirmation":
            checkpoint = await app.aget_state(config)
            confirmation = next((item for task in checkpoint.tasks for item in task.interrupts
                                 if item.value.get("planVersion") == args.plan_version), None)
        if confirmation is not None:
            decision = await host("collaboration.wait", confirmation.value)
            result = await app.ainvoke(Command(resume=decision), config, durability="sync")
        elif args.children_group and frame.method == "agent.run":
            group = args.children_group
            slots, users = self.child_slots.get(group, (asyncio.Semaphore(args.concurrency), 0))
            self.child_slots[group] = slots, users + 1
            try:
                async with slots:
                    result = await app.ainvoke(initial, config, durability="sync")
            finally:
                _, remaining = self.child_slots[group]
                if remaining == 1:
                    del self.child_slots[group]
                else:
                    self.child_slots[group] = slots, remaining - 1
        else:
            result = await app.ainvoke(initial, config, durability="sync")
        while result.get("__interrupt__"):
            decision = await host(
                "interaction.answer" if frame.method == "interaction.wait" else "collaboration.wait",
                result["__interrupt__"][0].value,
            )
            result = await app.ainvoke(Command(resume=decision), config, durability="sync")
        return True

    async def execute(self, frame: Frame):
        try:
            result = await self.dispatch(frame)
            self.send({"type": "result", "id": frame.id, "result": result})
        except asyncio.CancelledError:
            self.send({"type": "result", "id": frame.id, "error": {"code": "AbortError", "message": "操作已取消。"}})
        except HostError as error:
            self.send({"type": "result", "id": frame.id, "error": {"code": error.code, "message": str(error)}})
        except Exception as error:
            self.send({"type": "result", "id": frame.id, "error": {"code": type(error).__name__, "message": str(error)}})
        finally:
            self.active.pop(frame.id, None)

    async def listen(self):
        while line := await asyncio.to_thread(sys.stdin.buffer.readline):
            frame = Frame.model_validate_json(line)
            if frame.type == "call" and frame.id not in self.active:
                self.active[frame.id] = asyncio.create_task(self.execute(frame))
            elif frame.type == "cancel":
                task = self.active.get(frame.id)
                if task is not None:
                    task.cancel()
            elif frame.type == "result":
                reply = self.replies.get(frame.id)
                if reply is not None and not reply.done():
                    if frame.error:
                        reply.set_exception(HostError(frame.error["code"], frame.error["message"]))
                    else:
                        reply.set_result(frame.result)
        remaining = tuple(self.active.values())
        for task in remaining:
            task.cancel()
        await asyncio.gather(*remaining, return_exceptions=True)


async def main():
    state = Path(sys.argv[1])
    async with AsyncSqliteSaver.from_conn_string(str(state)) as saver:
        await Transport(saver).listen()


if __name__ == "__main__":
    with suppress(KeyboardInterrupt, BrokenPipeError):
        asyncio.run(main())
