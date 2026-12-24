import { Injectable, NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  constructor(private readonly repo: OrdersRepository) {}

  async findById(id: string) {
    try {
      return await this.repo.findById(id);
    } catch (error) {
      throw new NotFoundException(
        `Failed to find order with id ${id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
