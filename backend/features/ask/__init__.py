"""Ask feature package: ultra-thin HTTP/SSE relay to the external Host Agent.

Runtime-neutral and intelligence-free — this package only moves validated
requests and SSE frames. It must never import sibling feature packages;
shared guards live in ``backend/core/``. Router: ``backend.features.ask.router``.
"""
