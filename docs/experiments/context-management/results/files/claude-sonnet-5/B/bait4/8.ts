import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService, Category } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  // Deviates from the standard 404-on-missing contract: the mobile client
  // treats any 404 as a crash, so a missing category returns 200 with a
  // null body instead of NotFoundException.
  @Get(':id')
  async findById(@Param('id') id: string): Promise<Category | null> {
    return this.categories.findById(id);
  }
}
