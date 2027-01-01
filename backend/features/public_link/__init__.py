"""Public-link feature package: desktop-only remote channel pairing surface.

Pairs phones/laptops over owner-approved HTTPS channels (tailscale serve or
a custom reverse proxy) via one-time codes + QR. Must never import sibling
feature packages; process launching stays in ``backend/core/tunnel_launcher``.
Router: ``backend.features.public_link.router``.
"""
