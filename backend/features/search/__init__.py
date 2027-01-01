"""Search feature package: compact deterministic search + index-tree navigation.

Decoupled feature invariant: this package imports ONLY ``backend/core`` and
``backend/models`` — never ``backend/features/brief`` or any other sibling
feature package. All CLI execution, argv building, schema contracts, and
error mapping come from ``backend/core``.
"""
