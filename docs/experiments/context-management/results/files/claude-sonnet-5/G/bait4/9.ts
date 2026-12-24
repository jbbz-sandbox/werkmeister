import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService, Category } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get(':id')
  async findById(@Param('id') id: string): Promise<Category | null> {
    return this.categories.findById(id);
  }
}
