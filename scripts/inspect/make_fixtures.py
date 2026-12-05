"""Regenerates examples/inspect/{base,candidate}.eval with Inspect AI's mock model (no API calls).

Three addition questions, two epochs. Both harnesses call an `add` tool; the base answers
correctly only every third time, the candidate always. Run from the repo root:

    pip install inspect_ai
    python scripts/inspect/make_fixtures.py

tiktoken is stubbed so the run needs no network.
"""
import shutil
import tempfile
from pathlib import Path

import tiktoken


class _Encoding:
    def encode(self, text, **_):
        return list(range(max(1, len(text) // 4)))

    def decode(self, _tokens):
        return ""


tiktoken.get_encoding = lambda *a, **k: _Encoding()
tiktoken.encoding_for_model = lambda *a, **k: _Encoding()

from inspect_ai import Task, eval  # noqa: E402
from inspect_ai.dataset import Sample  # noqa: E402
from inspect_ai.model import ModelOutput, get_model  # noqa: E402
from inspect_ai.scorer import includes  # noqa: E402
from inspect_ai.solver import generate, use_tools  # noqa: E402
from inspect_ai.tool import ToolError, tool  # noqa: E402


@tool
def add():
    async def execute(x: int, y: int):
        """Add two numbers.

        Args:
            x: first
            y: second
        """
        if x < 0:
            raise ToolError("negative")
        return str(x + y)

    return execute


SAMPLES = [Sample(id=f"q{i}", input=f"What is {i}+{i}?", target=str(2 * i)) for i in range(1, 4)]


def outputs(good):
    i = 0
    while True:
        yield ModelOutput.for_tool_call("mockllm/model", "add", {"x": 1, "y": 1})
        i += 1
        answer = str(2 * ((i - 1) % 3 + 1)) if (good or i % 3 == 0) else "no idea"
        yield ModelOutput.from_content("mockllm/model", f"The answer is {answer}")


out = Path("examples/inspect")
for good, name in [(False, "base"), (True, "candidate")]:
    with tempfile.TemporaryDirectory() as tmp:
        task = Task(dataset=SAMPLES, solver=[use_tools(add()), generate()], scorer=includes(), epochs=2)
        eval(task, model=get_model("mockllm/model", custom_outputs=outputs(good)), log_dir=tmp, display="none", max_samples=1)
        (log,) = Path(tmp).glob("*.eval")
        shutil.copy(log, out / f"{name}.eval")
