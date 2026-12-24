import time


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # epoch ms, time of this indexing run — independent of product["updated_at"], so it's set even when that's absent
    doc["indexed_at"] = int(time.time() * 1000)
    return doc
