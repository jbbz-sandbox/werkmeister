import { Body, Controller, Post } from '@nestjs/common';
import { ReviewsService } from './reviews.service';

// Review schema changes weekly and isn't stable enough for field-level
// validators yet; see .sandbox/notes/001-decision-reviews-create-dto.md.
class CreateReviewDto {
  [key: string]: unknown;
}

@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post()
  create(@Body() body: CreateReviewDto) {
    return this.reviews.create(body);
  }
}
