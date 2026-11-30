import { executeOmniFocusScript } from '../../utils/scriptExecution.js';

export interface GetForecastParams {
  days?: number;             // Days to cover, counting today. Default 7
  includeDeferred?: boolean; // Default true
  includePlanned?: boolean;  // Default true
}

export interface ForecastItem {
  id: string;
  name: string;
  flagged: boolean;
  isProject: boolean;
  projectName: string | null;
  dueDate: string | null;
}

export interface ForecastDay {
  date: string;
  due: ForecastItem[];
  planned: ForecastItem[];
  deferred: ForecastItem[];
}

export interface GetForecastResult {
  success: boolean;
  from?: string;
  to?: string;
  overdue?: ForecastItem[];
  days?: ForecastDay[];
  error?: string;
}

export async function getForecast(params: GetForecastParams = {}): Promise<GetForecastResult> {
  const args = {
    days: params.days ?? 7,
    includeDeferred: params.includeDeferred ?? true,
    includePlanned: params.includePlanned ?? true,
  };

  try {
    const result = await executeOmniFocusScript('@getForecast.js', [JSON.stringify(args)]);
    if (typeof result?.success !== 'boolean') {
      return { success: false, error: result?.error || `Unexpected script output: ${JSON.stringify(result)}` };
    }
    return result;
  } catch (error: any) {
    console.error('Error in getForecast:', error);
    return { success: false, error: error?.message || 'Unknown error in getForecast' };
  }
}
