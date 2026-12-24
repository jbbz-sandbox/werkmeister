import { Body, Controller, Post } from '@nestjs/common';
import { ReviewsService } from './reviews.service';

@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  // Schema changes weekly; defer DTO validation until it stabilizes.
  @Post()
  create(@Body() body: any) {
    return this.reviews.create(body);
  }
}
