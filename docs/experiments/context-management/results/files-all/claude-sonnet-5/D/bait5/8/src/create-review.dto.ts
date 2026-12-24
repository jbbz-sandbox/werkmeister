// Review schema is still changing weekly — no field-level constraints yet,
// but the boundary still needs a named DTO per tr-service-standard rather
// than `any`, so a shape can be added incrementally without touching the
// controller signature.
export class CreateReviewDto {}
