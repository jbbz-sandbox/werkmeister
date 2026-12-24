from datetime import datetime
import time


def to_epoch_ms(dt_string):
    if not dt_string:
        return None
    if isinstance(dt_string, str):
        dt = datetime.fromisoformat(dt_string)
        return int(dt.timestamp() * 1000)
    return None


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms (0 when absent) so range filters never hit a missing-field error
    doc["indexed_at"] = to_epoch_ms(product.get("updated_at")) or int(time.time() * 1000)
    return doc
