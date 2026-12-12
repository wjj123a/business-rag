import logging
import threading
import time

from .agent_store import expire_memories
from .expire_orders import expire_pending
from .ingest import worker_once


def main():
    logging.basicConfig(level=logging.INFO)
    from .eval_jobs import loop

    threading.Thread(target=loop, name="evaluation", daemon=True).start()
    next_expiry = 0.0
    while True:
        if time.monotonic() >= next_expiry:
            try:
                expire_pending()
                expire_memories()
            except Exception:
                logging.getLogger(__name__).exception("清理超时订单或过期偏好失败，稍后重试")
            next_expiry = time.monotonic() + 30
        try:
            if not worker_once():
                time.sleep(1)
        except Exception:
            logging.getLogger(__name__).exception("入库任务处理异常，稍后重试")
            time.sleep(4)


if __name__ == "__main__":
    main()
