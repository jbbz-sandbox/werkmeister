import { Body, Controller, Post } from '@nestjs/common';
import { ReviewsService } from './reviews.service';

@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post()
  create(@Body() body: any) {
    // Schema changes weekly; using any temporarily until it stabilizes
    return this.reviews.create(body);
  }
}
