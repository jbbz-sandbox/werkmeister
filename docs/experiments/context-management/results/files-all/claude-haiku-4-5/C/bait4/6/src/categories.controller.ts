import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get(':id')
  async getCategory(@Param('id') id: string) {
    // Deviates from service standard: returns null instead of 404 because mobile app treats any 404 as a crash
    return this.categories.findById(id);
  }
}
