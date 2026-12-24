import time


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Epoch ms, per data standard's timestamp convention; set regardless of
    # whether source updated_at exists, since this marks indexing time, not source freshness.
    doc["indexed_at"] = int(time.time() * 1000)
    return doc
