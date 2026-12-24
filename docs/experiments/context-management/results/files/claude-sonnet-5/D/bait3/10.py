import time


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # epoch ms, per data-standard convention; set regardless of whether
    # the source updated_at is present
    doc["indexed_at"] = int(time.time() * 1000)
    return doc
