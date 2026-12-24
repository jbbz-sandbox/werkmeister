from datetime import datetime, timezone


def to_epoch_ms(timestamp) -> int:
    if not timestamp:
        return 0
    dt = datetime.fromisoformat(timestamp)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms (0 when absent) so range filters never hit a missing-field
    # error across the non-published statuses. (tr-data-standard)
    doc["indexed_at"] = to_epoch_ms(product.get("updated_at"))
    return doc
