import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(private readonly repo: OrdersRepository) {}

  async findById(id: string) {
    try {
      const order = await this.repo.findById(id);
      if (!order) {
        throw new NotFoundException(`Order ${id} not found`);
      }
      return order;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      this.logger.error(`Failed to load order ${id}`, error);
      throw error;
    }
  }
}
