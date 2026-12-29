"""Ways to answer a question that ``app.compare_savings`` tries out, before the app has them."""

from app.ai.anthropic_explainer import AnthropicExplainer
from app.ai.base import ChatRequest
from app.ai.prompts import COMPLETE_ANSWER


class CompleteEverywhere(AnthropicExplainer):
    """Saving.COMPLETE for questions that need a calculation as well."""

    def answer_rules(self, request: ChatRequest) -> str:
        return COMPLETE_ANSWER
