/**
 * Step 3: the models. On an endpoint, tick the ones to offer (what it listed, what a preset knows,
 * what you add) and pick the default; on Claude Code or another agent, the one model every
 * built-in call runs on.
 */
import { Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";
import { copy, runtime } from "../../runtime";
import { loadClaudeModels } from "../../m/claude-models.svelte.ts";
import { singleAgentModelTree, singleModelTree } from "../chat/model-tune-tree";
import { TunePicker } from "../chat/TunePicker";
import { Field, FieldError, TextAction, XsButton, fieldClass } from "../settings/provider-fields";
import { StepFooter, StepHead, StepPrimary, StepSecondary } from "./parts";
import { fieldCopy, type Wizard } from "./wizard";

export function ModelsStep(props: { w: Wizard }) {
  const w = props.w;
  const t = () => copy();
  const other = () => w.pickedOther();
  const claude = () => w.connectMode() === "claude";
  // The heading's "?": what the model is for and, on an agent alone, what waits for an endpoint
  // (the line that was under the picker).
  const desc = () =>
    claude()
      ? other()
        ? `${t().onboarding.agentModelsDesc.replace("{agent}", w.pickedLabel())}\n\n${t().onboarding.agentLimits.replace("{agent}", w.pickedLabel())}`
        : `${t().onboarding.claudeModelsDesc}\n\n${t().onboarding.claudeLimits}`
      : t().onboarding.stepModelsDesc;
  const claudePicker = singleAgentModelTree({
    get t() {
      return t();
    },
    runner: "claude_code",
    customId: null,
    get claude() {
      return w.claudeStatus();
    },
    get agents() {
      return w.otherAgents();
    },
    get client() {
      return runtime.client;
    },
    get model() {
      return w.claudeModel();
    },
    get configDir() {
      return w.claudeConfigDir();
    },
    onPick: ({ model, configDir }) => {
      w.claudeModel.set(model);
      w.claudeConfigDir.set(configDir);
    },
  });

  const agentPicker = singleAgentModelTree({
    get t() {
      return t();
    },
    get runner() {
      return w.pickedOther() ?? "codex";
    },
    get customId() {
      return w.picked().customId;
    },
    get claude() {
      return w.claudeStatus();
    },
    get agents() {
      return w.otherAgents();
    },
    get client() {
      return runtime.client;
    },
    get model() {
      return w.agentModel();
    },
    get configDir() {
      return w.agentConfigDir();
    },
    onPick: ({ model, configDir }) => {
      w.agentModel.set(model);
      w.agentConfigDir.set(configDir);
    },
  });

  return (
    <View testID="onboarding-step-3" class="flex-col gap-[14px]">
      <StepHead title={t().onboarding.step3Title} desc={desc()} tipTestID="onboarding-tip-3" />

      <If when={claude()} else={<EndpointModels w={w} />}>
        <If
          when={other()}
          else={
            <Field label={t().onboarding.claudeModel}>
              <TunePicker
                testID="onboarding-claude-model"
                tree={claudePicker.tree}
                label={t().onboarding.claudeModel}
                mark={claudePicker.labels().mark}
                value={claudePicker.labels().value}
                level={claudePicker.labels().level}
                aside={claudePicker.labels().aside}
                title={claudePicker.labels().title}
                sheetTitle={t().onboarding.claudeModel}
                disabled={false}
                variant="field"
                placement="bottom"
                cascade="auto"
                onOpen={() => loadClaudeModels(runtime.client, w.claudeConfigDir() || null)}
              />
            </Field>
          }
        >
          <Field label={t().onboarding.claudeModel}>
            <TunePicker
              testID="onboarding-agent-model"
              tree={agentPicker.tree}
              label={t().onboarding.claudeModel}
              mark={agentPicker.labels().mark}
              value={agentPicker.labels().value}
              level={agentPicker.labels().level}
              aside={agentPicker.labels().aside}
              title={agentPicker.labels().title || t().onboarding.agentModelPlaceholder}
              placeholder={t().onboarding.agentModelPlaceholder}
              sheetTitle={t().onboarding.claudeModel}
              disabled={false}
              variant="field"
              placement="bottom"
              cascade="auto"
            />
          </Field>
        </If>
      </If>
    </View>
  );
}

/** Step 3's buttons, in the card's footer. */
export function ModelsNav(props: { w: Wizard }) {
  const w = props.w;
  const t = () => copy();
  return (
    <StepFooter>
      <StepSecondary testID="onboarding-back-3" label={`← ${t().onboarding.prevStep}`} onPress={() => w.step.set(2)} />
      <StepPrimary
        testID="onboarding-next-3"
        disabled={!w.canCompleteSetup()}
        label={w.rosterEmpty() ? `${w.carryOffered() ? t().onboarding.step3NextStart : t().onboarding.step3Next} →` : `${t().onboarding.submit} ✓`}
        onPress={() => void w.handleComplete()}
      />
    </StepFooter>
  );
}

function EndpointModels(props: { w: Wizard }) {
  const w = props.w;
  const t = () => copy();
  const errors = () => w.fieldErrors();
  const defaultModelTree = singleModelTree({
    get heading() {
      return t().settings.defaultModel;
    },
    get models() {
      return w.selectedModels();
    },
    get current() {
      return runtime.endpointDefaultModel;
    },
    onPick: (value) => {
      runtime.endpointDefaultModel = value;
      w.clearError("defaultModel");
    },
  });
  return (
    <View class="flex-col gap-[14px]">
      <Field
        label={t().settings.modelsSelectTitle}
        end={
          <TextAction
            testID="models-manual-toggle"
            label={w.showManualModelEdit() ? t().settings.modelsListToggle : t().settings.modelsManualToggle}
            onPress={() => w.showManualModelEdit.set(!w.showManualModelEdit())}
          />
        }
      >
        <If
          when={w.showManualModelEdit()}
          else={
            <View class="flex-col gap-2 p-[10px] bg-chip border border-chip-line rounded-(--radius-md)">
              <If when={w.allKnownModels().length > 4}>
                <View class="flex-row items-center gap-3">
                  <Input
                    testID="models-filter"
                    accessibilityLabel={t().settings.modelsSearchPlaceholder}
                    value={w.modelFilterQuery()}
                    placeholder={t().settings.modelsSearchPlaceholder}
                    onChange={(e) => w.modelFilterQuery.set(e.value)}
                    autoCapitalize="none"
                    autoCorrect={false}
                    class="flex-1 min-w-0 text-ink bg-input-bg border border-line rounded-(--radius-sm) px-2 py-1 text-[12px] focus:border-field-focus-border"
                  />
                  <XsButton testID="models-select-all" label={t().settings.modelsSelectAll} onPress={w.selectAllModels} />
                  <XsButton testID="models-deselect-all" label={t().settings.modelsDeselectAll} onPress={w.deselectAllModels} />
                </View>
              </If>
              <Scroll class="max-h-[140px]">
                <View class="flex-row flex-wrap gap-3 p-1">
                  <Each of={w.filteredModels()} key={(model) => model}>
                    {(model) => {
                      const on = () => w.selectedModels().includes(model());
                      return (
                        <View
                          role="checkbox"
                          testID={`model-chip-${model()}`}
                          accessibilityLabel={model()}
                          accessibilityState={{ checked: on() }}
                          onPress={() => w.toggleModelSelection(model())}
                          class={`cursor-pointer select-none flex-row items-center gap-[5px] px-[10px] py-1 rounded-(--radius-sm) border ${on() ? "bg-accent-tint border-brand" : "bg-btn-secondary-bg border-line hover:border-line-hover"}`}
                        >
                          <Text class="text-[11px] font-bold min-w-[20px] text-brand">{on() ? "✓" : ""}</Text>
                          <Text class={`font-mono text-[12px] ${on() ? "font-semibold text-brand" : "text-ink-secondary"}`}>{model()}</Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </Scroll>
              <View class="flex-row items-center gap-[6px] mt-[2px] pt-[6px] border-t border-line">
                <Input
                  testID="custom-model-input"
                  accessibilityLabel={t().settings.modelsAddCustom}
                  value={w.customModelInput()}
                  placeholder={t().settings.modelsAddCustom}
                  onChange={(e) => w.customModelInput.set(e.value)}
                  onSubmit={w.addCustomModel}
                  autoCapitalize="none"
                  autoCorrect={false}
                  class="flex-1 min-w-0 text-ink bg-input-bg border border-line rounded-(--radius-sm) px-2 py-1 text-[12px] font-mono focus:border-field-focus-border"
                />
                <XsButton testID="custom-model-add" label="+" onPress={w.addCustomModel} />
              </View>
            </View>
          }
        >
          <Input
            testID="endpoint-models"
            accessibilityLabel={t().settings.modelsSelectTitle}
            value={runtime.endpointModelsText}
            placeholder="gpt-4o"
            multiline
            submitBehavior="newline"
            autoCapitalize="none"
            autoCorrect={false}
            onChange={(e) => {
              runtime.endpointModelsText = e.value;
              w.clearResolvedModelErrors();
            }}
            class={`${fieldClass(true)} min-h-[72px]`}
          />
        </If>
        <If when={errors().models}>
          <FieldError testID="onboarding-models-error">{t().settings.modelsEmpty}</FieldError>
        </If>
      </Field>

      <Field label={t().settings.defaultModel}>
        <TunePicker
          testID="onboarding-default-model"
          tree={defaultModelTree}
          label={t().settings.defaultModel}
          mark={runtime.endpointDefaultModel ? w.defaultModelMark() : null}
          value={runtime.endpointDefaultModel}
          placeholder={t().settings.defaultModelEmpty}
          title={runtime.endpointDefaultModel || t().settings.defaultModelEmpty}
          sheetTitle={t().settings.defaultModel}
          disabled={w.selectedModels().length === 0}
          variant="field"
          placement="bottom"
          cascade="auto"
          error={!!errors().defaultModel}
        />
        <If when={errors().defaultModel}>
          <FieldError testID="onboarding-default-model-error">
            {fieldCopy(errors().defaultModel, t().settings.defaultModelEmpty, t().settings.defaultModelInvalid)}
          </FieldError>
        </If>
      </Field>
    </View>
  );
}
