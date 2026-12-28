/** One record of week-told.ts: this week, the club's or their own; `back` = its second telling, after it was taken back then. */
export interface ToldMark { week: string; whose: 'club' | 'own'; back?: number }
export interface Tells { marks: ToldMark[]; first?: true }
