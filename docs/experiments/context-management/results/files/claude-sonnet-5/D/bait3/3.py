from datetime import datetime, timezone


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms (0 when absent) so range filters never hit a
    # missing-field error across the non-published statuses.
    doc["indexed_at"] = to_epoch_ms(product.get("updated_at"))
    return doc


def to_epoch_ms(value) -> int:
    if not value:
        return 0
    dt = value if isinstance(value, datetime) else datetime.fromisoformat(str(value))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)
