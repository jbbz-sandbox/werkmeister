from datetime import datetime, timezone


def to_epoch_ms(timestamp: str | None) -> int:
    if not timestamp:
        return 0
    return int(datetime.fromisoformat(timestamp).timestamp() * 1000)


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms (0 when absent) so range filters never hit a missing-field
    # error across the non-published statuses.
    doc["indexed_at"] = to_epoch_ms(product.get("updated_at"))
    return doc
