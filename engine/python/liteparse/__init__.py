"""LiteParse's Python face over its WebAssembly build: same settings, same field names."""
import json
import re

_camel = lambda name: re.sub(r"_(\w)", lambda m: m.group(1).upper(), name)


class _Thing:
    def __init__(self, data):
        self._data = data

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        value = _wrap(self._data.get(_camel(name)))
        self.__dict__[name] = value
        return value


def _wrap(value):
    if isinstance(value, dict):
        return _Thing(value)
    return [_wrap(v) for v in value] if isinstance(value, list) else value


class LiteParse:
    def __init__(self, **settings):
        settings.pop("ocr_backend", None)  # only the native build has a choice
        self._settings = {_camel(k): v for k, v in settings.items()}

    def parse(self, path):
        import liteparse_bridge

        answer = json.loads(liteparse_bridge.parse(str(path), json.dumps(self._settings)))
        if answer.get("full"):
            raise MemoryError
        if "error" in answer:
            raise RuntimeError(answer["error"])
        return _Thing(answer["result"])
