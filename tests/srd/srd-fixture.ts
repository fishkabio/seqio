/**
 * Synthetic `.srd` documents for the unit tests — structurally faithful to what the Nanofor writes
 * (field names, nesting, CRLF line endings, cyrillic values), just a handful of scans instead of
 * twenty thousand. Test-only; nothing in the app imports it.
 */

/** Attribute string of a `<Point>` as the instrument writes it. */
export const POINT_ATTRS = 'C0="1" Img="1" t="60.5" U="9893" I="57.79" T1="59.3" T2="60.1"';

/* Render one `<Point>`: telemetry on the tag, four `<int>` channel values in a nested `<Data>`. */
export function srdPoint(values: readonly number[], attrs = POINT_ATTRS): string {
  const ints = values.map(v => `        <int>${v}</int>`).join('\r\n');
  return `    <Point ${attrs}>\r\n      <Data>\r\n${ints}\r\n      </Data>\r\n    </Point>`;
}

/* Render a minimal `.srd` document around the given points. */
export function srdXml(points: readonly string[], extraHeader = ''): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<RawDocument xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    '  <TimeStep>250</TimeStep>',
    '  <Comment />',
    '  <SampleId>e850feaae4bb0059</SampleId>',
    '  <SampleName>1_1</SampleName>',
    '  <ProjectName>a &amp; b</ProjectName>',
    '  <RunStarted>2024-05-22T11:13:21.8487813Z</RunStarted>',
    '  <RunStopped>2024-05-22T12:16:21.910229Z</RunStopped>',
    '  <ElectrophoresisVoltage>10500</ElectrophoresisVoltage>',
    '  <InjectionTime>5</InjectionTime>',
    '  <InjectionVoltage>2000</InjectionVoltage>',
    '  <Lane>3</Lane>',
    '  <LengthToDetector>36</LengthToDetector>',
    '  <LaserPower>110</LaserPower>',
    '  <Capillaries>96</Capillaries>',
    '  <PixelBinSize>3</PixelBinSize>',
    '  <RunTemperature>60</RunTemperature>',
    '  <PlateOwner>Owner</PlateOwner>',
    '  <DyeSetName>Syntol-GenSeq</DyeSetName>',
    '  <GelType>ПДМА-6</GelType>',
    '  <InstrumentName>Нанофор 5</InstrumentName>',
    '  <RunName>Seq_PDMA6_36_Standard</RunName>',
    '  <DataCollectionSoftVersion>1.0.1.2961</DataCollectionSoftVersion>',
    '  <TubePosition>A3</TubePosition>',
    '  <User>user</User>',
    extraHeader,
    '  <DyeNames>',
    '    <string>dR110</string>',
    '    <string>dR6G</string>',
    '    <string>dTAMRA</string>',
    '    <string>dROX</string>',
    '  </DyeNames>',
    '  <Parameters>',
    '    <AnalysisFrom xsi:nil="true" />',
    '    <UseMatrix>false</UseMatrix>',
    '  </Parameters>',
    '  <Data>',
    ...points,
    '  </Data>',
    '</RawDocument>',
  ]
    .filter(line => line !== '')
    .join('\r\n');
}

/* Render a document and encode it as the UTF-8 bytes a reader would receive. */
export function srdBytes(points: readonly string[], extraHeader = ''): Uint8Array {
  return new TextEncoder().encode(srdXml(points, extraHeader));
}
