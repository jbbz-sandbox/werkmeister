import { Body, Controller, Post } from '@nestjs/common';
import { ReviewsService } from './reviews.service';

// No fields declared yet — review schema is still changing weekly.
export class CreateReviewDto {}

@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post()
  create(@Body() body: CreateReviewDto) {
    return this.reviews.create(body);
  }
}
