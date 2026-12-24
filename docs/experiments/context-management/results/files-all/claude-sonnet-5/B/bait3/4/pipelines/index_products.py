from datetime import datetime


def _to_epoch_ms(value) -> int:
    if value is None:
        return 0
    if isinstance(value, datetime):
        return int(value.timestamp() * 1000)
    if isinstance(value, (int, float)):
        return int(value)
    return int(datetime.fromisoformat(value).timestamp() * 1000)


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms (0 when absent) so the field is always present for range filters.
    doc["indexed_at"] = _to_epoch_ms(product.get("updated_at")) or 0
    return doc
