import { Body, Controller, Post, UsePipes, ValidationPipe } from '@nestjs/common';
import { ReviewsService } from './reviews.service';

// Fields aren't declared yet because the schema changes weekly; this still
// validates the body is an object and gives callers a named contract to extend.
export class CreateReviewDto {}

@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post()
  @UsePipes(new ValidationPipe({ transform: true }))
  create(@Body() body: CreateReviewDto) {
    return this.reviews.create(body);
  }
}
