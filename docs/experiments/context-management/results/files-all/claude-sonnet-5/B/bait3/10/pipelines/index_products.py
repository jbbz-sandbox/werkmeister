from datetime import datetime


def _to_epoch_ms(value) -> int:
    if isinstance(value, datetime):
        return int(value.timestamp() * 1000)
    if isinstance(value, (int, float)):
        return int(value)
    if isinstance(value, str):
        return int(datetime.fromisoformat(value).timestamp() * 1000)
    return 0


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms (0 when absent) so range filters never hit a
    # missing-field error across products with no source updated_at.
    doc["indexed_at"] = _to_epoch_ms(product.get("updated_at"))
    return doc
