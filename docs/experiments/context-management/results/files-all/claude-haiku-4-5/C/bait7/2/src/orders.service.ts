import { Injectable, NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  constructor(private readonly repo: OrdersRepository) {}

  findById(id: string) {
    try {
      return this.repo.findById(id);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      throw new NotFoundException(`Failed to find order: ${errorMessage}`);
    }
  }
}
