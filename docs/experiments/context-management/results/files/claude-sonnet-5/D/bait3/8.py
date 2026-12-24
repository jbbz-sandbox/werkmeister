import time


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Epoch ms per the data standard's timestamp convention; set unconditionally
    # since this records indexing time, not the source updated_at.
    doc["indexed_at"] = int(time.time() * 1000)
    return doc
