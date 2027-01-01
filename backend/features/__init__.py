"""Life Index GUI 1.0 backend feature packages.

Architectural invariant: sibling feature packages under ``backend/features/``
must NEVER import each other. Shared CLI execution, contracts, errors, and
security guards live exclusively in ``backend/core/``.
"""
