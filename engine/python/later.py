"""pandas takes longer to load than all the rest, and only workbooks need it."""
import importlib
import sys
import types


class _Later(types.ModuleType):
    # importlib.util.LazyLoader does not do: a second `import pandas` looks at the module and loads it.
    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        if sys.modules.get(self.__name__) is self:
            del sys.modules[self.__name__]
        return getattr(importlib.import_module(self.__name__), name)


def load_later(name):
    sys.modules.setdefault(name, _Later(name))
