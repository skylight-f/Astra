import type { PlanDay } from './taskPlanModel.js';

const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function PlanDayLabel({ day, zh }: { day: PlanDay; zh: boolean }) {
  const weekday = zh ? '周' + '日一二三四五六'[day.weekday] : weekdays[day.weekday];
  const label = zh ? day.mark : day.mark === '班' ? 'Work' : day.mark ? 'Off' : '';
  return (
    <time dateTime={day.date} className="plan-day-label">
      {day.date.slice(5).replace('-', '/')}
      <small>{label || weekday}</small>
    </time>
  );
}
