import { Injectable, NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  constructor(private readonly repo: OrdersRepository) {}

  async findById(id: string) {
    try {
      return await this.repo.findById(id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new NotFoundException(`Order ${id} not found: ${message}`);
    }
  }
}
