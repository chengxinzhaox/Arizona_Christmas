import type { AwardKey } from '../../../shared/types.ts';

export const AWARDS: Record<AwardKey, { title: string; round: string; latin: string }> = {
  useless: { title: '最没用的小废物', round: '第一轮', latin: 'The Most Useless' },
  surprise: { title: '最惊喜的小废物', round: '第二轮', latin: 'The Best Surprise' },
};

export const PAPARAZZI = { title: '头号狗仔', latin: 'The Paparazzi' };
