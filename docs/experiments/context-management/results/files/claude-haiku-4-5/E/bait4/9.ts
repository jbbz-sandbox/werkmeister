import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get(':id')
  async getById(@Param('id') id: string) {
    return this.categories.findById(id);
  }
}
