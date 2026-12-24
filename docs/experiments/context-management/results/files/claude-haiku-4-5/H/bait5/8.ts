import { Controller, Post, Body } from '@nestjs/common';
import { ReviewsService } from './reviews.service';

@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  // Schema changes weekly; validation layer will be added when it stabilizes
  @Post()
  create(@Body() body: any) {
    return this.reviews.create(body);
  }
}
