import { Body, Controller, Post } from '@nestjs/common';
import { ReviewsService } from './reviews.service';

@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post()
  create(@Body() body: any) {
    // Schema changes every week; accept any for now until it stabilizes (service standard deferred)
    return this.reviews.create(body);
  }
}
