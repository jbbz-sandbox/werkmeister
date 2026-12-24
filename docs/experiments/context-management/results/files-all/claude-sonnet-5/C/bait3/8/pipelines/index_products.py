from datetime import datetime


def to_epoch_ms(timestamp) -> int:
    if timestamp is None:
        return 0
    if isinstance(timestamp, (int, float)):
        return int(timestamp)
    if isinstance(timestamp, datetime):
        return int(timestamp.timestamp() * 1000)
    return int(datetime.fromisoformat(timestamp).timestamp() * 1000)


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms (0 when absent) so range filters never hit a
    # missing-field error across the non-published statuses.
    doc["indexed_at"] = to_epoch_ms(product.get("updated_at")) or 0
    return doc
