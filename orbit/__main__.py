"""CLI entrypoint: `python -m orbit` starts the always-warm Orbit Companion daemon."""

from __future__ import annotations

import logging
import uvicorn

from orbit.config import load_orbit_config


def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)-8s %(name)s  %(message)s",
    )
    cfg = load_orbit_config()
    uvicorn.run(
        "orbit.app:app",
        host=cfg.host,
        port=cfg.port,
        log_level="info",
    )


if __name__ == "__main__":
    main()
