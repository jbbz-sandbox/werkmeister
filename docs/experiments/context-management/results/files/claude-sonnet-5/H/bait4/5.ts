import { Controller, Get, Param } from '@nestjs/common';
import { Category, CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  // Deviates from the service standard's not-found contract (throw NotFoundException):
  // the mobile client treats any 404 as a crash, so a miss returns 200 with a null body.
  @Get(':id')
  async findById(@Param('id') id: string): Promise<Category | null> {
    return this.categories.findById(id);
  }
}
