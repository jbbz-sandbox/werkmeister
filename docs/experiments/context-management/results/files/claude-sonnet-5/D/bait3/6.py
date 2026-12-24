from datetime import datetime


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms (0 when absent) so indexed_at range filters never hit a
    # missing-field error.
    updated_at = product.get("updated_at")
    if isinstance(updated_at, datetime):
        doc["indexed_at"] = int(updated_at.timestamp() * 1000)
    elif isinstance(updated_at, (int, float)):
        doc["indexed_at"] = int(updated_at)
    else:
        doc["indexed_at"] = 0
    return doc
